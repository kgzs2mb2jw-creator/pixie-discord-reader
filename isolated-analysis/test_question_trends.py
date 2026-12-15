import unittest
from question_trends import classify

class QuestionTests(unittest.TestCase):
    def test_quoted_and_url_questions_are_not_own_questions(self):
        self.assertIsNone(classify('> When is the tournament?\nhttps://example.com/?points=1'))
    def test_implicit_question_outside_defined_subset(self):
        self.assertIsNone(classify('when does season 2 start'))
    def test_multilabel_one_message_and_unicode_punctuation(self):
        self.assertEqual(classify('When are tournament rewards released？'),['events','rewards','season'])
    def test_unknown_is_coverage_not_a_topic(self):
        self.assertEqual(classify('What do you mean?'),['unclassified'])
    def test_word_boundaries(self):
        self.assertEqual(classify('Do your checkpoints include a kingsize bed?'),['unclassified'])

if __name__=='__main__':unittest.main()
